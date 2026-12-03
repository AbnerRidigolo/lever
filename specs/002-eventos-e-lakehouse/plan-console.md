# Plano — Spec 002, etapa `console-002` (worktree de ordem 1)

> **Para agentes:** use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans para executar este plano tarefa por tarefa. Os passos usam checkbox (`- [ ]`).

**Objetivo:** entregar no console o catálogo de métricas (US-4), o plano e a calculadora de tamanho de amostra (US-5) e as páginas de resultados com SRM, CUPED, progresso e `data_through` (US-6, US-7, US-8 e AC-3.7). Isso cobre o FR-010.

**Arquitetura:** mesmo molde do console da spec 001.

- Funções de servidor em `apps/console/src/server/*`, testadas contra Postgres real.
- Server Actions finas, validadas com Zod.
- Páginas como Server Components.

O console só **lê** os resultados que o job `analysis` grava em `analysis_runs`, `experiment_results` e `srm_checks`; ele nunca calcula estatística. As regras de exibição (quando marcar "significativo", quando alertar) ficam numa função pura, `buildResultsView`, testada sem banco.

**Stack:** Next.js 16.4.2 (App Router), React 19.3.1, Drizzle 0.45.4, Zod 4.6.7, Vitest com Testcontainers e Playwright 1.64.1 (as versões já em `apps/console`).

**Spec:** `specs/002-eventos-e-lakehouse/spec.md`: US-4 a US-8, AC-3.7, FR-010, seções 7.1 e 8.4.

## Restrições globais

- TypeScript estrito, sem `any`. Exports nomeados, exceto onde o Next.js exige `default`. Código e commits em inglês; plano e README em português (AGENTS.md).
- Server Components por padrão; `"use client"` só onde há interatividade. Mutações via Server Actions com validação Zod.
- Banco só via Drizzle (`@lever/db`). Esta worktree **não cria migration**: as tabelas `metrics`, `experiment_metrics`, `analysis_runs`, `experiment_results`, `srm_checks` e as colunas de plano em `experiments` já existem (migration 0004).
- **Estatística é do autor.** O console não calcula p-valor, IC, correção de Holm nem tamanho de amostra; ele chama `@lever/stats` (D1) ou lê o que o `analysis` gravou.
- Constantes de `packages/schemas` usadas como estão: `SRM_P_VALUE_THRESHOLD = 0.001`, `GUARDRAIL_DEFAULT_ALPHA = 0.05`, `DEFAULT_ALPHA = 0.05`, `DEFAULT_POWER = 0.8`, `MAX_SECONDARY_METRICS = 10`, `experimentPlanSchema`, `metricDefinitionSchema`, `experimentMetricsSchema` e `experimentResultSchema`.
- Papéis da spec 001: `viewer` só lê; `editor` e `admin` alteram. Toda mutação de métrica gera auditoria com `resourceType: 'metric'` (002/AC-4.4).
- Testes citam o ID com prefixo: `it('002/AC-4.2: ...')`. Integração com Postgres real via Testcontainers, nunca mock do banco.
- Versões exatas e com pelo menos 2 semanas de publicação (corte: 19/11/2026). Nenhuma dependência nova é esperada.
- Logs com pino, sem dados pessoais.

## Foco da revisão

1. **Experimento sem resultado.** Sem nenhuma `analysis_run` com sucesso no ambiente, a página mostra "ainda sem resultados" e o plano, e nunca quebra. Se a última execução falhou, mostra a última com sucesso e um aviso com a data da falha (T6).
2. **Variante sem usuários ou controle ausente.** Uma variante com `users = 0`, ou uma linha de controle que falta, não pode gerar divisão por zero, `NaN` na tela nem "significativo" (T6).
3. **Métrica renomeada ou fora do experimento depois do cálculo.** Os resultados se ligam por `metric_id`. Uma métrica que já não está no experimento aparece numa seção "métricas removidas", sem papel (T6).
4. **Entrada absurda na calculadora.** Taxa de base 0 ou 1, MDE negativo, α fora de 0,001–0,2 e poder fora de 0,5–0,99 viram erro de formulário, nunca exceção nem `Infinity` salvo no experimento (T5).
5. **Ambiente pedido não existe.** Um `?env=` desconhecido volta para `production`, sem erro 500. O ambiente `development` aparece marcado como "ambiente de teste" (Q12, T7).

---

## 1. Decisões que preciso que você aprove

- **D1 — De onde vem o cálculo do tamanho de amostra.** A fórmula é estatística e é sua (AGENTS.md, seção 8). O `packages/stats` ainda não existe.

  **Proposta:**
  - O console importa `sampleSizePerVariant(input: SampleSizeInput): SampleSizeResult` de `@lever/stats`.
  - Essa assinatura, com o tipo, as fixtures do statsmodels e os testes, é entregue pela parte do agente na worktree `stats`, que eu planejo logo depois desta.
  - A tarefa da calculadora (T5) é a última deste plano e só começa depois que essa parte da `stats` entrar na `main`.
  - Enquanto você não implementa a função, ela lança `not implemented: reserved for author`, e a calculadora mostra "cálculo ainda indisponível". O plano do experimento pode ser preenchido à mão.
  - Os testes do console injetam a função de cálculo. A conferência dos números (002/AC-5.1, 5.5) fica nos testes do `packages/stats`.

  _Alternativa:_ esta worktree cria o `packages/stats` só com essa assinatura. Não recomendo, porque fatia o pacote entre duas worktrees.

- **D2 — Schemas novos em `packages/schemas`.** O console precisa de schemas de entrada que ainda não existem, e `packages/schemas` é compartilhado.

  **Proposta:** esta worktree acrescenta, só em `packages/schemas/src/console.ts`:
  - `metricInputSchema` (= `metricDefinitionSchema`);
  - `experimentMetricsInputSchema`;
  - `experimentPlanInputSchema`;
  - `resultsQuerySchema`.

  Nada existente muda. Nenhuma outra worktree em andamento mexe nesse arquivo.

- **D3 — Regras de exibição (não são estatística).** A função `buildResultsView` aplica estas regras sobre os números já calculados:

  | Regra                                                                                                                                                                   | De onde vem          |
  | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
  | **Significativo** = sem alerta de SRM **e** tamanho planejado atingido **e** `pValueAdjusted < alpha` do experimento                                                    | 002/AC-6.2, 6.3, 7.2 |
  | Direção desejada: o efeito vai na direção da métrica (`increase` com `deltaAbs > 0`, `decrease` com `deltaAbs < 0`)                                                     | 002/AC-6.2           |
  | **Alerta de SRM** quando o `p_value` do `srm_checks` é menor que `SRM_P_VALUE_THRESHOLD`; nesse caso nada fica significativo                                            | 002/AC-7.2           |
  | **Proteção piorou** quando `pValue < GUARDRAIL_DEFAULT_ALPHA` e o efeito vai na direção ruim, mesmo antes do tamanho planejado (o p-valor unilateral vem do `analysis`) | 002/AC-6.4, 8.4      |
  | **Progresso** = menor número de usuários entre as variantes ÷ `plannedSampleSize` (que é por variante, 002/AC-5.1), limitado a 100%                                     | 002/AC-5.4           |
  | **Sem tamanho planejado:** nada é marcado como significativo e a página pede o plano                                                                                    | 002/AC-6.3           |
  | Linha principal: o resultado com CUPED quando existir; o sem ajuste fica atrás de um seletor                                                                            | 002/AC-8.2           |

- **D4 — Qual execução a página mostra.** A página mostra a última `analysis_run` com `status = 'succeeded'` do ambiente escolhido. O `data_through` é o dessa execução e aparece junto dos resultados (002/AC-3.7). Os usuários excluídos (002/AC-6.6) vêm de `srm_checks.excluded_users`.

- **D5 — Trava das métricas.** Métricas e papéis de um experimento não mudam enquanto ele está `running` em algum ambiente. É a mesma regra e a mesma checagem que a spec 001 usa para os pesos (002/AC-4.3). O plano (tamanho, MDE, α e poder) segue a mesma trava.

## 2. Arquivos

| Arquivo                                                                                                  | Responsabilidade                                                                     |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `packages/schemas/src/console.ts` (+ `console.test.ts`)                                                  | Schemas de entrada da D2                                                             |
| `apps/console/src/server/metrics.ts`                                                                     | Catálogo: `listMetrics`, `getMetric`, `createMetric`, `updateMetric`, `deleteMetric` |
| `apps/console/src/server/experiment-metrics.ts`                                                          | `getExperimentSetup`, `setExperimentMetrics`, `setExperimentPlan`                    |
| `apps/console/src/server/sample-size.ts`                                                                 | `calculateSampleSize` (chama `@lever/stats`, injetável)                              |
| `apps/console/src/server/results.ts`                                                                     | `getExperimentResults` (leitura) e `buildResultsView` (regras da D3, pura)           |
| `apps/console/src/app/(app)/projects/[slug]/metrics/{page,[id]/page,actions}.tsx`                        | Páginas do catálogo                                                                  |
| `apps/console/src/app/(app)/projects/[slug]/experiments/[id]/{metrics-section,plan-section,actions}.tsx` | Métricas e plano na página do experimento                                            |
| `apps/console/src/app/(app)/projects/[slug]/experiments/[id]/results/page.tsx` + `components/results/*`  | Página de resultados                                                                 |
| `apps/console/src/app/(app)/projects/[slug]/layout.tsx`                                                  | Link "Métricas" na navegação                                                         |
| `apps/console/test/{metrics,experiment-metrics,sample-size,results,results-view}.test.ts`                | Testes                                                                               |
| `apps/console/e2e/{metrics,results}.spec.ts`, `e2e/prepare-db.ts`                                        | E2E e semente de resultados sintéticos                                               |
| `apps/console/README.md`, `README.md` (raiz)                                                             | Documentação                                                                         |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits. As tarefas sem número de AC explícito herdam os critérios da seção 4.

### T1 — `feat(schemas): add console inputs for metrics, plans and results`

**Produz** (em `packages/schemas/src/console.ts`):

- `metricInputSchema = metricDefinitionSchema`
- `experimentMetricsInputSchema = z.object({ metrics: experimentMetricsSchema })`
- `experimentPlanInputSchema = experimentPlanSchema`, com o refinamento: `mde.kind = 'relative'` exige `value <= 10`
- `resultsQuerySchema = z.object({ env: z.string().default('production'), adjust: z.enum(['cuped','none']).default('cuped') })`
- Os tipos inferidos de cada um.

- [ ] Teste `002/AC-4.2: experiment metrics input rejects two primaries and 11 secondaries`.
- [ ] Teste `002/AC-5.4: plan input rejects alpha 0.25 and negative mde`.
- [ ] Teste `results query defaults to production and cuped`.
- [ ] Implementar, rodar `npx vitest run packages/schemas` (esperado: passa) e commitar.

### T2 — `feat(console): manage the metric catalog with audit`

**Consome:** `ServiceContext`, `ProjectRef`, `requireRole` e `runMutation` (padrão de `server/flags.ts`).

**Produz** (em `server/metrics.ts`):

- `listMetrics(ctx, where)` → `Metric[]`
- `getMetric(ctx, where, id)`
- `createMetric(ctx, where, input: unknown)`
- `updateMetric(ctx, where, id, input: unknown)`
- `deleteMetric(ctx, where, id)`

Os erros seguem `server/errors.ts`: `conflict` para chave repetida ou métrica em uso, `forbidden` para `viewer`.

- [ ] Testes de integração (Testcontainers):
  - `002/AC-4.1: creates conversion, mean and ratio metrics with their own fields`
  - `002/AC-4.1: rejects a mean metric without valueProperty`
  - `002/AC-4.4: create, update and delete write audit entries with resourceType metric`
  - `002/AC-4.4: a metric used by an experiment cannot be deleted` (espera `conflict`)
  - `duplicate key in the same project is a conflict`
  - `viewer cannot create a metric`
- [ ] Implementar, rodar `npx vitest run --project console test/metrics.test.ts` (esperado: passa) e commitar.

### T3 — `feat(console): add metric catalog pages`

- [ ] `/projects/[slug]/metrics`: lista com chave, nome, tipo e direção, mais um formulário de criação que mostra os campos conforme o tipo (`valueProperty` só em `mean`, `denominatorEventName` só em `ratio`).
- [ ] `/projects/[slug]/metrics/[id]`: edição e exclusão, com o erro de "em uso" na tela.
- [ ] Link "Métricas" no layout do projeto.
- [ ] Actions validadas com `metricInputSchema`, no padrão `action-form`.
- [ ] Rodar `npx tsc --noEmit -p apps/console` e `npx eslint apps/console` (esperado: limpo) e commitar.

### T4 — `feat(console): attach metrics and a sample-size plan to experiments`

**Produz** (em `server/experiment-metrics.ts`):

- `getExperimentSetup(ctx, where, experimentId)` → `{ metrics: { metric, role }[], plan: ExperimentPlan, locked: boolean }`
- `setExperimentMetrics(ctx, where, experimentId, input: unknown)`
- `setExperimentPlan(ctx, where, experimentId, input: unknown)`

As duas mutações recusam com `conflict` quando o experimento está `running` (D5) e gravam auditoria com `resourceType: 'experiment'`.

- [ ] Testes de integração:
  - `002/AC-4.2: exactly one primary, up to 10 secondary, any guardrails`
  - `002/AC-4.3: metrics and roles cannot change while running`
  - `002/AC-4.3: changes are allowed again when paused`
  - `002/AC-5.4: the plan is saved on the experiment`
  - `unknown metric key is a validation error`
- [ ] Seções "Métricas" e "Plano" na página do experimento, com aviso de trava quando `locked`.
- [ ] Rodar os testes (esperado: passam) e commitar.

### T5 — `feat(console): sample-size calculator backed by @lever/stats`

**Depende** da parte do agente na worktree `stats` (D1).

**Consome:**

- `sampleSizePerVariant(input: SampleSizeInput): SampleSizeResult`, de `@lever/stats`
- `SampleSizeInput` e `SampleSizeResult`, de `@lever/schemas`, definidos lá

**Produz:** `calculateSampleSize(input: unknown, compute = sampleSizePerVariant)` → `{ ok: true, perVariant: number } | { ok: false, reason: 'invalid' | 'unavailable' }`. O motivo é `unavailable` quando a função lança `not implemented`.

O formulário vive na seção "Plano". Para `conversion`, pede taxa de base, MDE e tipo; para `mean`, média e desvio padrão (002/AC-5.2). O α e o poder já vêm preenchidos, e o número de variantes sai do experimento (002/AC-5.3). O botão "usar este tamanho" grava via `setExperimentPlan`.

- [ ] Testes:
  - `002/AC-5.1: passes base rate, mde, alpha and power through to stats`
  - `002/AC-5.3: passes the variant count for multiple comparisons`
  - `returns unavailable while stats is not implemented`
  - `rejects base rate 0 and 1 and negative mde` (Foco 4)
- [ ] Implementar, rodar os testes e commitar.

### T6 — `feat(console): read experiment results and apply display rules`

**Produz:**

- `getExperimentResults(ctx, where, experimentId, query: unknown)` → `ResultsView | { empty: true, plan, lastFailure? }`
- `buildResultsView(input: { experiment, plan, metrics, results, srm, run }): ResultsView`, pura.

O tipo `ResultsView` é local ao console, em `server/results.ts`:

```ts
type ResultsView = {
  environment: { key: string; isTest: boolean };
  dataThrough: Date;
  progress: number;
  plannedReached: boolean;
  srmAlert: boolean;
  excludedUsers: number;
  removedMetrics: MetricRow[];
  sections: { role: MetricRole; exploratory: boolean; metrics: MetricRow[] }[];
};
// MetricRow:
//   { metric, adjusted: VariantRow[] | null, unadjusted: VariantRow[] }
// VariantRow:
//   { variantKey, users, value, deltaAbs, deltaRel, ciLow, ciHigh, pValueAdjusted,
//     significant, desiredDirection: boolean | null, guardrailWorse: boolean }
```

- [ ] Testes unitários de `buildResultsView`, com números de exemplo:
  - `002/AC-6.2: significant only when adjusted p < alpha and planned size reached`
  - `002/AC-6.2: reports whether the effect goes in the desired direction`
  - `002/AC-6.3: nothing is significant before the planned size`
  - `002/AC-6.4: a guardrail that worsens is flagged before the planned size`
  - `002/AC-7.2: srm p 0.0009 shows the alert and clears every significance`
  - `002/AC-7.3: srm p 0.005 does not alert`
  - `002/AC-8.2: the cuped row is primary and the unadjusted one is kept`
  - `002/AC-5.4: progress is min variant users over planned, capped at 1`
  - `zero users and a missing control never yield NaN or significance` (Foco 2)
  - `results of a metric no longer on the experiment go to removedMetrics` (Foco 3)
- [ ] Testes de integração de `getExperimentResults`, com linhas inseridas em `analysis_runs`, `experiment_results` e `srm_checks`:
  - `002/AC-3.7: dataThrough comes from the latest succeeded run`
  - `002/AC-6.6: excludedUsers comes from srm_checks`
  - `002/AC-6.7: defaults to production and marks development as a test environment`
  - `a failed latest run falls back to the last succeeded one with lastFailure` (Foco 1)
  - `no run at all returns empty with the plan` (Foco 1)
- [ ] Implementar, rodar os testes e commitar.

### T7 — `feat(console): experiment results page`

- [ ] `/experiments/[id]/results?env=&adjust=`, validado com `resultsQuerySchema`. Um `env` desconhecido volta para `production` (Foco 5).
- [ ] Ordem na página:
  1. alerta de SRM no topo;
  2. seletor de ambiente, com o selo "ambiente de teste" em `development`;
  3. `data_through`, progresso e usuários excluídos;
  4. aviso de "olhar antes do fim" quando o tamanho planejado não foi atingido;
  5. tabelas por papel: a primária primeiro, as secundárias com o aviso "exploratórias", as de proteção com destaque quando pioram;
  6. seletor "com CUPED / sem ajuste".
- [ ] Na tabela, cada variante não controle mostra: usuários, valor no controle e na variante, efeito absoluto e relativo, IC de 95%, p-valor e o selo "significativo" (002/AC-6.1).
- [ ] Link "Resultados" na página do experimento.
- [ ] Rodar tsc e eslint (esperado: limpo) e commitar.

### T8 — `test(console): e2e for metrics and results; docs`

- [ ] Em `e2e/prepare-db.ts`, semear para o experimento `checkout-layout`: uma `analysis_run` com sucesso, resultados com e sem CUPED e um `srm_checks` com `p_value = 0.00003`.
- [ ] Teste `metrics.spec.ts`, `002/AC-4.1`: criar uma métrica de conversão e ligá-la como primária.
- [ ] Teste `results.spec.ts`:
  - `002/AC-7.2`: o alerta de SRM aparece acima dos resultados e nada está marcado como significativo;
  - `002/AC-3.7`: a data `data_through` aparece;
  - `002/AC-8.2`: o seletor troca as tabelas.
- [ ] Atualizar o `apps/console/README.md` e o README da raiz (seção "Estado atual").
- [ ] Rodar `npx playwright test` em `apps/console` (esperado: passa) e commitar.

### T9 — Verificação final (sem commit, salvo correções)

- [ ] Rodar `npx turbo run lint typecheck test` e `npx prettier --check .`. Esperado: tudo passa.
- [ ] Rodar o E2E do console.
- [ ] Preencher a seção 5 com os commits, os desvios e a lista de FR e AC cobertos.

## 4. Cobertura da spec nesta etapa

| Item da spec                                                        | Onde                                   |
| ------------------------------------------------------------------- | -------------------------------------- |
| 002/AC-4.1, 4.4                                                     | T2, T3, T8                             |
| 002/AC-4.2, 4.3                                                     | T1, T4                                 |
| 002/AC-5.1, 5.2, 5.3 (passagem ao `stats`)                          | T5                                     |
| 002/AC-5.4                                                          | T4, T6                                 |
| 002/AC-6.1 a 6.4, 6.6, 6.7, 7.2, 7.3 (exibição), 8.2, 3.7 (console) | T6, T7, T8                             |
| FR-010                                                              | T3 a T8                                |
| 002/AC-5.5 e os valores da fórmula                                  | Fora: `packages/stats` (autor)         |
| 002/AC-6.5, 7.1, 8.1, 8.3, 8.4 (cálculo)                            | Fora: `analysis`, `stats` e `pipeline` |
| 002/AC-9.5 (console mostra o intervalo de ponta a ponta)            | Fora: `quality-002`                    |

## 5. Execução

_A preencher na T9._
