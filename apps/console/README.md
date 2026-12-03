# apps/console

Console do Lever (Next.js, App Router): login, papéis, projetos, flags, experimentos, segmentos, API keys, auditoria, catálogo de métricas, plano do experimento e resultados. Specs: [001](../../specs/001-plataforma-base/spec.md) e [002](../../specs/002-eventos-e-lakehouse/spec.md). Planos: [001](../../specs/001-plataforma-base/plan-console.md) e [002](../../specs/002-eventos-e-lakehouse/plan-console.md).

## Como rodar

Com o banco migrado e o seed aplicado (veja o README da raiz):

```bash
pnpm build
pnpm --filter @lever/console dev        # http://localhost:3000
```

1. Entre com `admin@lever.local`, o admin do seed.
2. O link de acesso chega no Mailpit, em <http://localhost:8025>.
3. Só entra quem um admin cadastrou como membro de algum projeto.

O login pelo GitHub aparece quando `AUTH_GITHUB_ID` e `AUTH_GITHUB_SECRET` estão definidos. Para isso, crie um OAuth App no GitHub com a callback `http://localhost:3000/api/auth/callback/github`.

## Como funciona

- **Camada de servidor (`src/server/`):** toda operação recebe `{ db, userId }`, confere o papel no projeto e valida a entrada com Zod.
- **Mutações (`runMutation`):** cada mudança, sua auditoria e a nova versão de configuração vão na mesma transação. O trigger do banco avisa o serviço de decisão.
- **Server Actions (`src/app/actions/`):** passam por `runAction`. Sem sessão, a resposta é 401; com papel insuficiente, 403 (`forbidden()`); com um recurso de outro projeto, 404.
- **Interface:** Server Components por padrão. Componentes cliente só nos editores de regras e variantes e nos formulários.

## Métricas, plano e resultados (spec 002)

- **Métricas** (`/projects/<slug>/metrics`): catálogo do projeto (conversão, média e razão). `editor` e `admin` criam, editam e apagam; `viewer` só lê. Toda mudança gera auditoria com `resourceType: 'metric'`. Uma métrica ligada a um experimento não pode ser apagada.
- **Experimento:** a página tem as seções de métricas (uma principal, até 10 secundárias, proteções à vontade) e de plano (tamanho de amostra por variante, MDE, α e poder). Enquanto o experimento está `running` em algum ambiente, métricas, papéis e plano ficam travados.
- **Calculadora de tamanho de amostra:** chama `sampleSizePerVariant` de `@lever/stats`. A fórmula é do autor; até existir, a calculadora mostra "cálculo ainda indisponível" e o plano é preenchido à mão.
- **Resultados** (`/projects/<slug>/experiments/<id>/results?env=&adjust=`): mostra a última execução do `analysis` com sucesso no ambiente (`env` desconhecido volta para `production`; `development` aparece como "ambiente de teste"). O console não calcula estatística: lê `analysis_runs`, `experiment_results` e `srm_checks` e aplica só regras de exibição (`buildResultsView`). Nada é marcado como significativo com alerta de SRM, sem plano ou antes do tamanho planejado. `adjust=cuped` (padrão) mostra as linhas com CUPED quando existem; `adjust=none`, as sem ajuste.

## Testes

```bash
pnpm --filter @lever/console test       # integração com Postgres real (Testcontainers)
pnpm test:e2e                           # Playwright: precisa de Postgres e Mailpit no ar
```

O E2E cria o banco `lever_e2e`, separado do de desenvolvimento, e sobe o console na porta 3100 e o serviço de decisão na 4100. Ele semeia resultados sintéticos do experimento `checkout-layout` em `production` (uma execução com sucesso, linhas com e sem CUPED e um SRM com p = 0,00003) em `e2e/prepare-db.ts`. Rode `pnpm build` antes: o console sobe com `next start`.
