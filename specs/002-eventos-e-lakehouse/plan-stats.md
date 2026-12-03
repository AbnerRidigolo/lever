# Plano — Spec 002, etapa `stats` (worktree de ordem 1, parte do agente)

> **Para agentes:** use a skill `superpowers:subagent-driven-development` (recomendada) ou `superpowers:executing-plans` para executar este plano tarefa a tarefa. Os passos usam caixas (`- [ ]`) para acompanhar o progresso.

| Campo       | Valor                                                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Spec        | `specs/002-eventos-e-lakehouse/spec.md` (aprovada em 27/11/2026)                                                              |
| Etapa       | `stats` (seção 12, ordem 1). A implementação é do **autor**; este plano cobre só a parte do agente                            |
| Status      | Aguardando aprovação das decisões D1 a D8                                                                                     |
| Escopo      | `packages/stats` (novo) e um arquivo novo em `packages/schemas` (`src/stats.ts`, D2)                                          |
| Depende de  | `base-002` mesclado (`variantStatsSchema`, `meanStatsSchema`, `ratioStatsSchema`, `srmInputSchema`, `experimentResultSchema`) |
| Desbloqueia | `console-002` T5 (calculadora) e a worktree `analysis`; os testes ficam prontos para o autor                                  |

**Objetivo:** criar o pacote `@lever/stats` com as assinaturas da estatística da seção 8, os tipos de entrada e saída em Zod, as fixtures de referência e os testes derivados da spec. Toda função lança `new Error('not implemented: reserved for author')`. Nenhuma fórmula é implementada em `src/`.

**Arquitetura:** o mesmo molde de `packages/evaluation`, que já tem código reservado ao autor.

- `src/*.ts`: uma função por método, com JSDoc que cita a fórmula esperada (seção 8.3) e o FR/AC.
- `test/*.test.ts`: suíte normal, verde desde já (contratos, fixtures válidas contra os schemas, exports estáveis).
- `test/author/*.author.test.ts`: testes que exigem a implementação, fora do `pnpm test` e rodados com `pnpm --filter @lever/stats test:author` (D1).
- `test/fixtures/reference.json` e `test/fixtures/generate.py`: valores esperados e o script que os gera (D5).

**Stack:** TypeScript 6.0.3, Zod 4.6.7 (via `@lever/schemas`), Vitest 5.0.5, Python 3 só da biblioteca padrão para gerar fixtures. Nenhuma dependência nova.

**Spec:** seções 7 (US-5 a US-9), 8 (8.2 a 8.6), 9 (ADR-008), 12 (linha `stats`), NFR-005, FR-009 (parte de cálculo), Q7, Q10.

## Restrições globais

- **Nada de estatística em `src/`.** Nem helpers "inofensivos" como CDF normal, quantil t, média ou variância a partir das somas. Tudo isso é do autor (AGENTS.md). Os testes podem conter **valores** esperados, nunca uma implementação de referência em TypeScript.
- TypeScript estrito, sem `any`, exports nomeados. Código em inglês; plano e README em português.
- Tipos vêm de `packages/schemas` via `z.infer`. **Não duplicar** o que já existe em `packages/schemas/src/analysis.ts`: `MeanStats`, `RatioStats`, `VariantStats`, `SrmInput`, `ExperimentResult`, `ResultMethod`, `ExperimentPlan`, `MdeKind`, `DEFAULT_ALPHA`, `DEFAULT_POWER`, `SRM_P_VALUE_THRESHOLD`, `GUARDRAIL_DEFAULT_ALPHA`.
- `packages/schemas` é compartilhado: esta worktree só **acrescenta** o arquivo `src/stats.ts` e uma linha no `index.ts` (D2). Nenhum schema existente muda. Sem migration.
- Testes citam o ID com prefixo: `it('002/AC-7.3: ...')`.
- Tolerância contra a referência: relativa de 1e-6 (seção 8.6). Tamanho de amostra: inteiro exato e `raw` com 1e-6 (o AC-5.5 pede 1%, a seção 8.6 é mais estrita e prevalece).
- Simulações com semente fixa (seção 8.6).
- O CI tem que continuar verde com as funções lançando `not implemented` (D1).

## Foco da revisão

1. **Valores das fixtures.** Cada número em `reference.json` sai de `generate.py` com a fórmula comentada. Os casos dos ACs batem com a spec: SRM 10.000×10.400 dá p = 0,0051 (sem alerta) e 10.000×10.600 dá p = 2,91e-5 (alerta); base 10%, MDE 1 p.p. dá 14.749 por variante ("cerca de 14.750").
2. **Interpretações da seção 8.3 ("a confirmar pelo autor").** Os testes fixam escolhas que a spec não detalha (D6). Se o autor discordar, muda a fixture, não o teste.
3. **Nomes estáveis.** `sampleSizePerVariant`, `SampleSizeInput` e `SampleSizeResult` são os nomes que o `plan-console.md` (D1, T5) já consome. `compareVariants` é o ponto de entrada do `analysis`.
4. **Casos de borda viram erro, não `NaN`.** `n < 2`, variância zero, média do controle zero e pesos zerados têm teste que exige um `StatsInputError` (D7), nunca `NaN` ou `Infinity`.
5. **Fixtures validadas pelos schemas.** A suíte normal faz `parse` de toda entrada de `reference.json` com os schemas de `@lever/schemas`, então uma fixture incoerente quebra o CI hoje, antes do autor começar.

---

## 1. Decisões que preciso que você aprove

- **D1 — Como os testes ficam verdes antes da implementação.** Mesmo molde de `packages/evaluation`:
  - `vitest.config.ts` roda `test/**/*.test.ts` e exclui `test/author/**`;
  - `vitest.author.config.ts` roda só `test/author/**/*.author.test.ts`;
  - script `test:author` no `package.json`; o README do pacote diz como mover os testes para a suíte principal quando todos passarem.

  _Alternativa:_ `it.fails` na suíte principal. Não recomendo: um teste que "falha certo" passa também quando a função lança por outro motivo, e o autor teria de remover centenas de marcações. `describe.skip` esconde os testes de vez.

- **D2 — Tipos novos em `packages/schemas/src/stats.ts`.** A seção 8 manda os tipos para `packages/schemas`, e o console (T5) importa `SampleSizeInput` e `SampleSizeResult` de lá. Proposta, só acréscimos:
  - `sampleSizeInputSchema`: união discriminada por `metricType`:
    - `conversion`: `{ baseRate: (0,1) aberto, mde: { kind: MdeKind, value > 0 } }`, e `baseRate + mde absoluto < 1`;
    - `mean`: `{ baseMean: number, baseSd > 0, mde: { kind, value > 0 } }` (relativo exige `baseMean != 0`);
    - comuns: `alpha` (0,001 a 0,2, padrão `DEFAULT_ALPHA`), `power` (0,5 a 0,99, padrão `DEFAULT_POWER`), `variants` (inteiro ≥ 2, incluindo o controle).
    - `ratio` fica fora (US-5 só fala de conversão e média).
  - `sampleSizeResultSchema`: `{ perVariant: int ≥ 1, total: int, alphaPerComparison: number, raw: number }`.
  - `comparisonOptionsSchema`: `{ alpha (padrão 0,05), alternative: 'two-sided' | 'greater' | 'less' (padrão 'two-sided') }`. O unilateral serve às métricas de proteção (seção 8.4).
  - `comparisonResultSchema`: `{ method: ResultMethod, valueControl, valueTreatment, deltaAbs, deltaRel, ciLow, ciHigh, ciRelLow, ciRelHigh, statistic, df: number | null, pValue, cuped: boolean, theta: number | null }`. Os campos batem um a um com `experimentResultSchema`, para o `analysis` montar a linha sem conversão.
  - `srmResultSchema`: `{ chi2, df, pValue, expected: Record<variantKey, number>, mismatch: boolean }`. O `mismatch` usa `SRM_P_VALUE_THRESHOLD`.
  - `cupedThetaSchema` não é preciso: θ é um `number`.

  _Alternativa:_ tipos em `packages/stats`. Contraria a seção 8 e obriga o console a importar tipos do pacote do autor.

- **D3 — Assinaturas públicas de `@lever/stats`.** Todas lançam `not implemented: reserved for author`.

  | Função                 | Assinatura                                                                                                                                                                          | Método (seção 8.3)                                                          |
  | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
  | `proportionsZTest`     | `(control: MeanStats, treatment: MeanStats, options?: ComparisonOptions) => ComparisonResult`                                                                                       | z com variância combinada para o p-valor; IC de Wald (não combinado)        |
  | `welchTTest`           | `(control: MeanStats, treatment: MeanStats, options?) => ComparisonResult`                                                                                                          | t de Welch, gl de Welch–Satterthwaite; IC com quantil t                     |
  | `ratioDeltaTest`       | `(control: RatioStats, treatment: RatioStats, options?) => ComparisonResult`                                                                                                        | variância da razão pelo método delta; teste z                               |
  | `cupedTheta`           | `(variants: readonly MeanStats[]) => number`                                                                                                                                        | θ = cov(x, y) / var(x) com as variantes juntas                              |
  | `cupedAdjust`          | `(control: MeanStats, treatment: MeanStats, theta: number, metricType: 'conversion' \| 'mean', options?) => ComparisonResult`                                                       | médias ajustadas e o mesmo teste da métrica sobre a variância ajustada (D6) |
  | `srmTest`              | `(input: SrmInput) => SrmResult`                                                                                                                                                    | qui-quadrado de aderência, gl = k − 1                                       |
  | `holmAdjust`           | `(pValues: readonly number[]) => number[]`                                                                                                                                          | Holm–Bonferroni, ordem de entrada preservada, monotônico, limitado a 1      |
  | `sampleSizePerVariant` | `(input: SampleSizeInput) => SampleSizeResult`                                                                                                                                      | duas amostras, aproximação normal, bicaudal (D6)                            |
  | `compareVariants`      | `(metricType: MetricType, control: VariantStats['stats'], treatment: VariantStats['stats'], options?: ComparisonOptions & { cuped?: boolean; theta?: number }) => ComparisonResult` | despacha para as funções acima; é o que o `analysis` chama                  |

  `compareVariants` é roteamento, não estatística, mas também fica para o autor para que ele decida a política de CUPED sem bloqueio (por exemplo, θ calculado por fora com `cupedTheta`). Se você preferir, o agente escreve só o `switch`. A opção `theta?` existe porque o θ é das variantes juntas (seção 8.3): com 3 ou mais variantes, o `analysis` passa `cupedTheta(todasAsVariantes)` e todas as comparações com o controle usam o mesmo θ.

- **D4 — Erros de entrada.** `StatsInputError extends Error` (exportado, com `code: 'insufficient_data' | 'zero_variance' | 'zero_control_mean' | 'invalid_input'`). A classe é código ao redor, não estatística, e o agente a implementa. A validação da entrada dentro de cada função (inclusive o `parse` com os schemas) fica no corpo reservado, para não misturar código do agente com o do autor; os testes de borda exigem `StatsInputError` com o `code` certo.

- **D5 — Fixtures sem scipy.** A seção 8.6 pede valores "gerados por scipy e statsmodels". O ambiente não tem scipy. Proposta:
  - `test/fixtures/generate.py` usa só a biblioteca padrão (`math`, `statistics.NormalDist`) e uma beta incompleta regularizada (fração contínua, Numerical Recipes 6.4) para a distribuição t. A conferência do script: `t(0,975; 10) = 2,228138851986`, igual à tabela.
  - Cada valor tem a fórmula ao lado no script; `reference.json` é a saída versionada (`python3 generate.py > reference.json`).
  - O README pede ao autor uma conferência única com scipy/statsmodels (`scipy.stats.ttest_ind_from_stats(..., equal_var=False)`, `statsmodels.stats.proportion.proportions_ztest`, `NormalIndPower().solve_power`) e registra o resultado. Para conversão, `NormalIndPower` com `effect_size = mde / sqrt((p1q1 + p2q2)/2)` dá a mesma fórmula da D6.

- **D6 — Interpretações que os testes fixam (seção 8.3 está "a confirmar pelo autor").**
  1. Conversão: p-valor com variância **combinada** (`p̂ = (y_c + y_t)/(n_c + n_t)`); IC de Wald com variâncias **separadas**.
  2. Variâncias amostrais com `n − 1`.
  3. Efeito relativo: `delta / média do controle`, IC pelo método delta com quantil **normal** em todas as métricas: `Var(rel) = Var_t / μ_c² + μ_t² Var_c / μ_c⁴`, onde `Var_v` é a variância da média.
  4. Razão: `R = Σnum / Σden`; `Var(R) = (s²_num/μ_d² − 2 μ_n s_nd/μ_d³ + μ_n² s²_den/μ_d⁴) / n`.
  5. CUPED: θ das variantes juntas (somas agregadas); média ajustada `ȳ_v − θ (x̄_v − x̄_todos)`; variância ajustada por variante `s²_y − 2θ s_xy + θ² s²_x`; o teste é o mesmo da métrica (z de Wald para conversão, Welch para média). Para conversão ajustada, o p-valor usa a variância ajustada (não combinada), porque a combinação perde sentido depois do ajuste.
  6. Tamanho de amostra: `n = (z_{1−α'/2} + z_{power})² (p₁q₁ + p₂q₂) / mde²` para conversão e `n = 2 (z_{1−α'/2} + z_{power})² σ² / mde²` para média, com `α' = α / (variants − 1)` (Bonferroni, conservador em relação ao Holm da seção 8.4, AC-5.3); resultado arredondado para cima. MDE relativo vira absoluto multiplicando pela base.
  7. SRM: esperado = total × peso / 10.000; gl = k − 1.
  8. Holm: `p_(i) ajustado = max_{j≤i} min(1, (m − j + 1) p_(j))`.
- **D7 — Simulações (AC-9.2 a 9.4 e CUPED da seção 8.6) ficam em `packages/stats`.** O NFR-005 diz "testes de simulação em `packages/stats`". O gerador sintético de estatísticas suficientes (PRNG `mulberry32` com semente fixa e Box–Muller) é código de teste em `test/author/simulate.ts`, não estatística do produto. A `quality-002` reaproveita o mesmo gerador ou só referencia os testes.
- **D8 — Pacote não publicado.** `private: true`, como `@lever/evaluation`; o console e o `analysis` usam `workspace:*`.

## 2. Arquivos

| Arquivo                                                                                                                               | Responsabilidade                                  |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `packages/schemas/src/stats.ts` (+ `stats.test.ts`), `src/index.ts`                                                                   | Schemas da D2                                     |
| `packages/stats/{package.json,tsconfig.json,tsconfig.build.json,eslint.config.js,vitest.config.ts,vitest.author.config.ts,README.md}` | Pacote, no molde de `packages/evaluation`         |
| `packages/stats/src/{proportions,welch,ratio,cuped,srm,holm,sample-size,compare,errors,index}.ts`                                     | Assinaturas (D3) e `StatsInputError` (D4)         |
| `packages/stats/test/fixtures/{generate.py,reference.json}`                                                                           | Valores de referência (D5)                        |
| `packages/stats/test/fixtures.test.ts`, `test/exports.test.ts`                                                                        | Suíte normal: fixtures válidas e exports estáveis |
| `packages/stats/test/author/{reference,edge-cases,simulation}.author.test.ts`, `test/author/{load-reference,simulate}.ts`             | Testes do autor                                   |

## 3. Tarefas

Cada tarefa vira um commit em Conventional Commits.

### T1 — `feat(schemas): add sample-size, comparison and srm result schemas`

**Produz** os schemas e tipos da D2 em `packages/schemas/src/stats.ts`, reexportados em `index.ts`.

- [ ] Testes em `stats.test.ts`:
  - `002/AC-5.1: sample-size input accepts base 10%, absolute mde 0.01, alpha 0.05, power 0.8`
  - `002/AC-5.2: mean input requires a positive base standard deviation`
  - `002/AC-5.3: variants must be at least 2`
  - `rejects base rate 0 and 1, negative mde, alpha 0.25 and power 0.995`
  - `rejects a conversion base plus absolute mde at or above 1`
  - `comparison result fields map onto experimentResultSchema` (monta uma `ExperimentResult` a partir de um `ComparisonResult` de exemplo e faz `parse`)
- [ ] Implementar os schemas, rodar `npx vitest run` em `packages/schemas` (esperado: passa) e commitar.

### T2 — `feat(stats): scaffold @lever/stats with reserved signatures`

**Produz** o pacote com as assinaturas da D3 e `StatsInputError` (D4).

**Interfaces:** como na tabela da D3. Exemplo do molde (igual ao de `packages/evaluation/src/assignment.ts`):

```ts
// RESERVED FOR THE AUTHOR (AGENTS.md): two-sample size, normal approximation, two-sided (spec 002, 8.3).
// Tests derived from the spec are in test/author/. Requirements: 002/AC-5.1 to 5.3, 5.5.
export function sampleSizePerVariant(_input: SampleSizeInput): SampleSizeResult {
  throw new Error('not implemented: reserved for author');
}
```

- [ ] Copiar `package.json`, configs de TypeScript, ESLint e Vitest de `packages/evaluation`, trocando o nome para `@lever/stats` e a descrição.
- [ ] Escrever `src/*.ts` com JSDoc (fórmula da D6 e IDs) e `src/index.ts` com os exports.
- [ ] Teste `test/exports.test.ts`: `exports the names consumed by console and analysis` (confere `typeof` de `sampleSizePerVariant`, `compareVariants`, `srmTest`, `holmAdjust`, `cupedTheta`, `cupedAdjust`, `proportionsZTest`, `welchTTest`, `ratioDeltaTest`, `StatsInputError`).
- [ ] Rodar `pnpm install`, `pnpm --filter @lever/stats typecheck lint test` (esperado: passa) e commitar.

### T3 — `test(stats): add reference fixtures generated from closed forms`

**Produz** `generate.py` (anexo A) e `reference.json`, e o teste de suíte normal `test/fixtures.test.ts`:

- `every reference input parses with @lever/schemas` (`meanStatsSchema`, `ratioStatsSchema`, `srmInputSchema`, `sampleSizeInputSchema`);
- `reference.json is what generate.py prints` (roda só se `python3` existir; senão `it.skip` com motivo).

Valores (todos de `generate.py`; arredondados aqui, completos no JSON):

| Caso                       | Entrada                                                                                                                                                        | Esperado                                                                                                                                                                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversão (z)              | controle n=10.000, ΣY=1.000; tratamento n=10.000, ΣY=1.100                                                                                                     | Δ=0,01; z=2,306634774; p=0,021075189; IC [0,001504059; 0,018495941]; Δrel=0,1, IC rel [0,010870113; 0,189129887]; p unilateral `greater`=0,010537595                                                                                    |
| Média (Welch)              | controle n=50, ΣY=500, ΣY²=5.441 (média 10, s²=9); tratamento n=40, ΣY=460, ΣY²=5.914 (11,5; 16)                                                               | Δ=1,5; gl=70,616063975; t=1,969596493; p=0,052808203; IC [−0,018685116; 3,018685116]; Δrel=0,15, IC rel [−0,006558066; 0,306558066]                                                                                                     |
| Razão (delta)              | controle n=1.000, Σnum=2.000, Σnum²=6.000, Σden=10.000, Σden²=120.000, Σnd=24.000; tratamento n=1.000, 2.300, 7.000, 10.200, 125.000, 27.000                   | R_c=0,2, Var=1,2012012e-5; R_t=0,225490196, Var=1,1346006e-5; Δ=0,025490196; z=5,274182896; p=1,3334887e-7; IC [0,016017664; 0,034962728]                                                                                               |
| CUPED (média)              | controle n=1.000, ΣY=10.000, ΣY²=125.000, ΣX=9.000, ΣX²=100.000, ΣXY=105.000; tratamento n=1.000, 10.500, 135.000, 9.100, 102.000, 110.000 (correlação ≈ 0,68) | θ=0,771697866; x̄=9,05; médias ajustadas 10,038584893 e 10,461415107; Δ=0,422830213; gl=1.996,615584; t=2,570081627; p=0,010239391; IC [0,100181055; 0,745479372]; EP ajustado 0,164520 contra 0,223159 sem ajuste (variância 46% menor) |
| SRM 002/AC-7.3             | 10.000 × 10.400, 50/50                                                                                                                                         | χ²=7,843137; p=0,005101400; sem alerta                                                                                                                                                                                                  |
| SRM 002/AC-7.3             | 10.000 × 10.600, 50/50                                                                                                                                         | χ²=17,475728; p=2,9099921e-5; alerta                                                                                                                                                                                                    |
| SRM 3 variantes            | 5.000 / 5.100 / 9.800, pesos 2.500/2.500/5.000 bps                                                                                                             | esperado 4.975/4.975/9.950; χ²=5,527638; gl=2; p=0,063050512 (= e^(−χ²/2))                                                                                                                                                              |
| SRM perfeito               | 10.000 × 10.000                                                                                                                                                | χ²=0; p=1                                                                                                                                                                                                                               |
| Holm                       | [0,01; 0,04; 0,03]                                                                                                                                             | [0,03; 0,06; 0,06]                                                                                                                                                                                                                      |
| Holm                       | [0,02] / [0,3; 0,6]                                                                                                                                            | [0,02] / [0,6; 0,6]                                                                                                                                                                                                                     |
| Amostra 002/AC-5.1         | base 0,10, MDE absoluto 0,01, α 0,05, poder 0,8, 2 variantes                                                                                                   | raw=14.748,045021 → 14.749                                                                                                                                                                                                              |
| Amostra (relativo)         | base 0,10, MDE relativo 10%                                                                                                                                    | igual: 14.749                                                                                                                                                                                                                           |
| Amostra 002/AC-5.2         | média 100, dp 50, MDE absoluto 5                                                                                                                               | raw=1.569,775947 → 1.570                                                                                                                                                                                                                |
| Amostra 002/AC-5.3         | como AC-5.1, 3 variantes (α' = 0,025)                                                                                                                          | raw=17.859,964044 → 17.860                                                                                                                                                                                                              |
| Amostra α 0,01 / poder 0,9 | base 0,05, MDE relativo 20%                                                                                                                                    | raw=15.459,683269 → 15.460                                                                                                                                                                                                              |

- [ ] Copiar o anexo A para `test/fixtures/generate.py`, rodar `python3 generate.py > reference.json` e conferir contra a tabela.
- [ ] Escrever `test/fixtures.test.ts`, rodar (esperado: passa) e commitar.

### T4 — `test(stats): add reference and edge-case tests for the author`

**Produz** `test/author/reference.author.test.ts`, `edge-cases.author.test.ts` e `load-reference.ts` (lê e valida o JSON, helper `expectClose(actual, expected, 1e-6)` relativo).

- [ ] Testes de referência (um `it` por linha da tabela da T3, com o ID):
  - `002/AC-6.1: conversion z test matches the reference effect, interval and p-value`
  - `002/AC-6.1: welch t test matches the reference ...`
  - `002/AC-6.1 / Q7: ratio delta method matches the reference ...`
  - `002/AC-6.1: relative effect interval matches the delta-method reference`
  - `002/AC-6.4: one-sided guardrail p-value matches the reference`
  - `002/AC-8.1: cuped theta and adjusted effect match the reference`
  - `002/AC-8.3: cuped interval is narrower than the unadjusted one on correlated data`
  - `002/AC-8.4: users without history (x = 0) are kept: n is unchanged after adjustment`
  - `002/AC-7.1: srm chi-square matches the reference for two and three variants`
  - `002/AC-7.3: 10,000 vs 10,400 is not a mismatch; 10,000 vs 10,600 is`
  - `002/AC-6.2 / 8.4: holm adjustment matches the reference and keeps input order`
  - `002/AC-5.1: 10% base and 1 pp mde need 14,749 users per variant`
  - `002/AC-5.1: a relative mde gives the same size as the equivalent absolute mde`
  - `002/AC-5.2: mean metric uses base mean and standard deviation`
  - `002/AC-5.3: three variants apply the multiple-comparison correction`
  - `002/AC-5.5: every sample-size case is within 1e-6 of the reference`
  - `compareVariants dispatches by metric type and sets method` (`z_test_proportions`, `welch_t_test`, `delta_method`)
- [ ] Testes de borda (Foco 4), todos esperando `StatsInputError` com o `code`:
  - variante com `n < 2`; variância zero nas duas variantes; média de controle zero no relativo; denominador zero na razão; `holmAdjust([])` devolve `[]`; p fora de [0, 1].
- [ ] Rodar `pnpm --filter @lever/stats test:author`: **esperado falhar** com `not implemented: reserved for author` em todos (anotar o número de testes). Rodar `pnpm --filter @lever/stats test`: passa. Commitar.

### T5 — `test(stats): add seeded simulations for a/a, coverage, power and cuped`

**Produz** `test/author/simulate.ts` (D7) e `simulation.author.test.ts`, com `testTimeout` de 60 s.

- `simulate.ts`: `mulberry32(seed)`, `normal(rng)` por Box–Muller, `bernoulli(rng, p)`, e `simulateMeanStats({ n, mean, sd, rho?, xMean?, xSd? }, rng): MeanStats` e `simulateConversionStats({ n, p }, rng)`, que acumulam ΣY, ΣY², ΣX, ΣX², ΣXY em memória.
- Testes:
  - `002/AC-9.2: 1,000 a/a experiments at alpha 0.05 give 3.6% to 6.4% false positives` (conversão, p=0,10, n=5.000 por variante, semente 2002);
  - `002/AC-9.3: 95% intervals contain the injected effect in 93.6% to 96.4% of 1,000 runs` (média 10, dp 5, efeito 0,3, n=2.000);
  - `002/AC-9.4: with the planned size for power 0.8, 200 runs detect the effect 74% to 86% of the time` (usa `sampleSizePerVariant` para base 0,10 e MDE 0,01: n = 14.749);
  - `002/AC-8.3 (8.6): with correlation 0.7, cuped cuts effect variance by at least 40% and stays unbiased within 2 standard errors over 1,000 runs`.
- [ ] Rodar `test:author` (esperado: falha com `not implemented`), `test` (esperado: passa) e commitar.

### T6 — `docs(stats): document the reserved package` e verificação final

- [ ] `packages/stats/README.md` no molde do de `packages/evaluation`: o que é reservado, `test:author`, número de testes, as interpretações da D6 para confirmar, o pedido de conferência com scipy/statsmodels (D5) e "quando todos passarem, mover `test/author/` para a suíte principal".
- [ ] Rodar `npx turbo run lint typecheck test` e `npx prettier --check .` (esperado: passa) e `pnpm --filter @lever/stats test:author` (esperado: só falhas `not implemented`).
- [ ] Commitar o README e preencher a seção 5.

## 4. Cobertura da spec nesta etapa

| Item da spec                                   | Onde                    | Observação                                        |
| ---------------------------------------------- | ----------------------- | ------------------------------------------------- |
| Seção 8.2 (contrato gold → análise)            | T3 (fixtures validadas) | Os schemas já existem (`base-002`)                |
| Seção 8.3 (métodos), ADR-008                   | T2 (assinaturas), T4    | Implementação: autor                              |
| Seção 8.4 (Holm, proteção unilateral)          | T1, T4                  |                                                   |
| Seção 8.6 (referência, simulação, CUPED)       | T3, T4, T5              |                                                   |
| 002/AC-5.1, 5.2, 5.3, 5.5                      | T1, T4, T5              | Passagem pelo console: `console-002` T5           |
| 002/AC-6.1, 6.2 (cálculo), 6.4 (p unilateral)  | T4                      | Exibição: console                                 |
| 002/AC-7.1, 7.3                                | T4                      | Alerta na tela (7.2): console                     |
| 002/AC-8.1, 8.3, 8.4                           | T4, T5                  | Covariável e janela de 14 dias: `pipeline` (gold) |
| 002/AC-9.2, 9.3, 9.4, NFR-005                  | T5                      | Passam quando o autor implementar                 |
| FR-009 (parte de cálculo)                      | T2 a T5                 | Leitura da gold e gravação: `analysis`            |
| Q7 (ratio com método delta), Q10 (α do SRM)    | T4                      |                                                   |
| 002/AC-5.4, 6.3, 6.5 a 6.7, 7.2, 8.2, 9.1, 9.5 | Fora                    | Console, pipeline, `traffic`, `quality-002`       |
| Implementação das funções                      | Fora                    | **Autor**                                         |

## 5. Execução

Etapa `stats` (parte do agente) concluída em `claude/brave-pasteur-hva3py`.

- T4: 23 testes do autor (17 de referência, 6 de borda); T5: 4 simulações com semente fixa. Total de 27 em `test:author`, todos falhando só com `not implemented: reserved for author`. Suíte normal: 4 testes verdes.
- `generate.py` ganhou o caso `cupedNoHistory` (AC-8.4) e o campo `metric` virou `metricType` nas linhas de tamanho de amostra.
- Cobertos: AC-5.1 a 5.3, 5.5, 6.1, 6.2, 6.4, 7.1, 7.3, 8.1, 8.3, 8.4, 9.2 a 9.4. Ficam para o autor: a implementação e a conferência com scipy/statsmodels (README).

## Anexo A — `packages/stats/test/fixtures/generate.py`

Gera `reference.json` só com a biblioteca padrão. As fórmulas são as da D6.

```python
import math, json
from statistics import NormalDist
N=NormalDist()
def betacf(a,b,x):
    MAXIT,EPS,FPMIN=500,3e-16,1e-300
    qab,qap,qam=a+b,a+1,a-1; c=1; d=1-qab*x/qap
    d=1/(d if abs(d)>FPMIN else FPMIN); h=d
    for m in range(1,MAXIT):
        m2=2*m; aa=m*(b-m)*x/((qam+m2)*(a+m2))
        d=1+aa*d; d=FPMIN if abs(d)<FPMIN else d; c=1+aa/c; c=FPMIN if abs(c)<FPMIN else c; d=1/d; h*=d*c
        aa=-(a+m)*(qab+m)*x/((a+m2)*(qap+m2))
        d=1+aa*d; d=FPMIN if abs(d)<FPMIN else d; c=1+aa/c; c=FPMIN if abs(c)<FPMIN else c; d=1/d; de=d*c; h*=de
        if abs(de-1)<EPS: break
    return h
def ibeta(a,b,x):
    if x<=0: return 0.0
    if x>=1: return 1.0
    bt=math.exp(math.lgamma(a+b)-math.lgamma(a)-math.lgamma(b)+a*math.log(x)+b*math.log(1-x))
    return bt*betacf(a,b,x)/a if x<(a+1)/(a+b+2) else 1-bt*betacf(b,a,1-x)/b
def t_sf2(t,df): return ibeta(df/2,0.5,df/(df+t*t))  # two-sided p
def t_ppf(q,df):
    lo,hi=0.0,100.0
    for _ in range(200):
        mid=(lo+hi)/2
        if 1-t_sf2(mid,df)/2<q: lo=mid
        else: hi=mid
    return (lo+hi)/2
out={}
print("check t .975 df10", t_ppf(0.975,10))
z=N.inv_cdf(0.975)
# A conversion z
nc,yc,nt,yt=10000,1000,10000,1100
pc,pt=yc/nc,yt/nt; d=pt-pc
pp=(yc+yt)/(nc+nt); se0=math.sqrt(pp*(1-pp)*(1/nc+1/nt)); zs=d/se0; p=2*(1-N.cdf(abs(zs)))
se=math.sqrt(pc*(1-pc)/nc+pt*(1-pt)/nt)
vc,vt=pc*(1-pc)/nc,pt*(1-pt)/nt
rel=d/pc; serel=math.sqrt(vt/pc**2+pt**2*vc/pc**4)
out['conversion']=dict(control=dict(n=nc,sumY=yc),treatment=dict(n=nt,sumY=yt),valueControl=pc,valueTreatment=pt,deltaAbs=d,ciLow=d-z*se,ciHigh=d+z*se,z=zs,pValue=p,deltaRel=rel,ciRelLow=rel-z*serel,ciRelHigh=rel+z*serel)
# B Welch from sufficient stats
def mom(n,s,s2):
    m=s/n; v=(s2-n*m*m)/(n-1); return m,v
c=dict(n=50,sumY=500,sumY2=5441); t=dict(n=40,sumY=460,sumY2=5914)
mc,vc=mom(**{'n':c['n'],'s':c['sumY'],'s2':c['sumY2']}); mt,vt=mom(t['n'],t['sumY'],t['sumY2'])
a,b=vc/c['n'],vt/t['n']; se=math.sqrt(a+b); df=(a+b)**2/(a*a/(c['n']-1)+b*b/(t['n']-1))
ts=(mt-mc)/se; p=t_sf2(abs(ts),df); q=t_ppf(0.975,df)
out['welch']=dict(control=c,treatment=t,meanControl=mc,varControl=vc,meanTreatment=mt,varTreatment=vt,deltaAbs=mt-mc,df=df,t=ts,pValue=p,tCrit=q,ciLow=mt-mc-q*se,ciHigh=mt-mc+q*se)
# C ratio delta
def rstat(n,sumNum,sumNum2,sumDen,sumDen2,sumNumDen):
    mn,md=sumNum/n,sumDen/n
    vn=(sumNum2-n*mn*mn)/(n-1); vd=(sumDen2-n*md*md)/(n-1); cov=(sumNumDen-n*mn*md)/(n-1)
    r=mn/md; var=(vn/md**2-2*mn*cov/md**3+mn**2*vd/md**4)/n
    return r,var,(vn,vd,cov)
rc=dict(n=1000,sumNum=2000,sumNum2=6000,sumDen=10000,sumDen2=120000,sumNumDen=24000)
rt=dict(n=1000,sumNum=2300,sumNum2=7000,sumDen=10200,sumDen2=125000,sumNumDen=27000)
R1,V1,m1=rstat(**rc); R2,V2,m2=rstat(**rt)
print("ratio moments",m1,m2, "corr",m1[2]/math.sqrt(m1[0]*m1[1]),m2[2]/math.sqrt(m2[0]*m2[1]))
d=R2-R1; se=math.sqrt(V1+V2); zs=d/se
out['ratio']=dict(control=rc,treatment=rt,ratioControl=R1,varRatioControl=V1,ratioTreatment=R2,varRatioTreatment=V2,deltaAbs=d,z=zs,pValue=2*(1-N.cdf(abs(zs))),ciLow=d-z*se,ciHigh=d+z*se)
# E CUPED (mean metric)
cc=dict(n=1000,sumY=10000,sumY2=125000,sumX=9000,sumX2=100000,sumXY=105000)
ct=dict(n=1000,sumY=10500,sumY2=135000,sumX=9100,sumX2=102000,sumXY=110000)
def cm(s):
    n=s['n'];my=s['sumY']/n;mx=s['sumX']/n
    return n,my,mx,(s['sumY2']-n*my*my)/(n-1),(s['sumX2']-n*mx*mx)/(n-1),(s['sumXY']-n*mx*my)/(n-1)
N_=cc['n']+ct['n']
ty={k:cc[k]+ct[k] for k in cc if k!='n'}
myp=ty['sumY']/N_; mxp=ty['sumX']/N_
covp=(ty['sumXY']-N_*mxp*myp)/(N_-1); varxp=(ty['sumX2']-N_*mxp*mxp)/(N_-1)
theta=covp/varxp
res={}
for name,s in (('control',cc),('treatment',ct)):
    n,my,mx,vy,vx,cxy=cm(s)
    print(name,'corr',cxy/math.sqrt(vx*vy))
    res[name]=(n,my-theta*(mx-mxp),vy-2*theta*cxy+theta**2*vx,vy)
(n1,a1,va1,vy1),(n2,a2,va2,vy2)=res['control'],res['treatment']
A,B=va1/n1,va2/n2; se=math.sqrt(A+B); df=(A+B)**2/(A*A/(n1-1)+B*B/(n2-1)); ts=(a2-a1)/se; q=t_ppf(0.975,df)
seu=math.sqrt(vy1/n1+vy2/n2)
out['cuped']=dict(control=cc,treatment=ct,theta=theta,meanXPooled=mxp,adjMeanControl=a1,adjMeanTreatment=a2,adjVarControl=va1,adjVarTreatment=va2,deltaAbs=a2-a1,df=df,t=ts,pValue=t_sf2(abs(ts),df),ciLow=a2-a1-q*se,ciHigh=a2-a1+q*se,seAdjusted=se,seUnadjusted=seu)
# F SRM
def srm(users,w):
    T=sum(users); e=[T*x/sum(w) for x in w]; chi=sum((o-x)**2/x for o,x in zip(users,e)); k=len(users)-1
    p=2*(1-N.cdf(math.sqrt(chi))) if k==1 else (math.exp(-chi/2) if k==2 else None)
    return dict(users=users,weightsBps=w,expected=e,chi2=chi,df=k,pValue=p,alert=p<0.001)
out['srm']=[srm([10000,10400],[5000,5000]),srm([10000,10600],[5000,5000]),srm([5000,5100,9800],[2500,2500,5000]),srm([10000,10000],[5000,5000])]
# G Holm
def holm(ps):
    m=len(ps); o=sorted(range(m),key=lambda i:ps[i]); adj=[0]*m; run=0
    for r,i in enumerate(o): run=max(run,min(1,(m-r)*ps[i])); adj[i]=run
    return adj
out['holm']=[dict(p=[0.01,0.04,0.03],adjusted=holm([0.01,0.04,0.03])),dict(p=[0.02],adjusted=holm([0.02])),dict(p=[0.3,0.6],adjusted=holm([0.3,0.6]))]
# H sample size
def ssc(p,mde,alpha=0.05,power=0.8,k=1):
    za=N.inv_cdf(1-alpha/(2*k)); zb=N.inv_cdf(power); p2=p+mde
    raw=(za+zb)**2*(p*(1-p)+p2*(1-p2))/mde**2; return raw,math.ceil(raw)
def ssm(sd,mde,alpha=0.05,power=0.8,k=1):
    za=N.inv_cdf(1-alpha/(2*k)); zb=N.inv_cdf(power); raw=2*(za+zb)**2*sd**2/mde**2; return raw,math.ceil(raw)
out['sampleSize']=[
 dict(case='AC-5.1 abs',metric='conversion',baseRate=0.10,mde=dict(kind='absolute',value=0.01),variants=2,raw=ssc(0.10,0.01)[0],perVariant=ssc(0.10,0.01)[1]),
 dict(case='relative 10%',metric='conversion',baseRate=0.10,mde=dict(kind='relative',value=0.10),variants=2,raw=ssc(0.10,0.01)[0],perVariant=ssc(0.10,0.01)[1]),
 dict(case='AC-5.2 mean',metric='mean',baseMean=100,baseSd=50,mde=dict(kind='absolute',value=5),variants=2,raw=ssm(50,5)[0],perVariant=ssm(50,5)[1]),
 dict(case='AC-5.3 3 variants',metric='conversion',baseRate=0.10,mde=dict(kind='absolute',value=0.01),variants=3,raw=ssc(0.10,0.01,k=2)[0],perVariant=ssc(0.10,0.01,k=2)[1]),
 dict(case='alpha .01 power .9',metric='conversion',baseRate=0.05,mde=dict(kind='relative',value=0.20),variants=2,raw=ssc(0.05,0.01,0.01,0.9)[0],perVariant=ssc(0.05,0.01,0.01,0.9)[1]),
]
print(json.dumps(out,indent=1))
```

Na T3, o script recebe dois ajustes sem mudar valores: comentários com a fórmula em cada bloco (como na D6) e os campos extras já conferidos neste plano (IC relativo do Welch, p unilateral da conversão e `alphaPerComparison`). A linha de conferência `t(0,975; 10)` vira `assert`.

## Dúvidas para o autor

1. D6.5: na conversão com CUPED, o p-valor usa a variância ajustada separada por variante (sem combinar). Confirma?
2. D6.6: o AC-5.3 pede "a correção da seção 8.4" (Holm), mas o Holm não tem tamanho de amostra fechado. Usar Bonferroni (α / número de tratamentos) no planejamento está bom?
3. D6.3: o IC relativo usa quantil normal mesmo no Welch. Prefere o quantil t com os gl de Welch?
4. D3: `compareVariants` fica com você ou o agente escreve o `switch` por tipo de métrica?
